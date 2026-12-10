import { FolderPlus, LoaderCircle, PanelLeftClose, Search } from "lucide-react";
import { Button } from "@/renderer/components/ui/button";
import { TooltipProvider } from "@/renderer/components/ui/tooltip";
import type { WorkbenchApi } from "@/shared/workbench";
import type { UIStrings } from "./strings";
import { WindowControls } from "./WindowControls";

export function WorkspaceStartup({
  api,
  text,
  error,
  onRetry,
  onError,
}: {
  api?: WorkbenchApi;
  text: UIStrings;
  error: string;
  onRetry: () => void;
  onError: (reason: unknown) => void;
}) {
  return (
    <TooltipProvider delay={450}>
      <div className="wb-app has-sidebar" data-workbench-startup="">
        <div className="wb-layout">
          <aside className="wb-sidebar wb-startup-sidebar" aria-label={text.projects}>
            <header className="wb-sidebar-header">
              <span className="wb-icon-button wb-startup-icon" aria-hidden="true">
                <PanelLeftClose size={16} />
              </span>
              <div className="wb-brand">
                <strong>Oint</strong>
              </div>
              <span className="wb-icon-button wb-startup-icon" aria-hidden="true">
                <Search size={16} />
              </span>
              <span className="wb-icon-button wb-startup-icon" aria-hidden="true">
                <FolderPlus size={16} />
              </span>
            </header>
            <div className="wb-startup-projects" aria-busy={!error}>
              <h2 className="wb-sidebar-section-title">{text.workspaces}</h2>
              <div className="wb-startup-placeholders" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>
            <p className="wb-startup-status" role="status">
              {!error && <LoaderCircle size={14} className="wb-spinning" aria-hidden="true" />}
              {error ? text.connectionFailed : text.loading}
            </p>
          </aside>
          <main className="wb-main">
            <header className="wb-content-header">
              <div className="wb-breadcrumb">Oint</div>
            </header>
            {error ? (
              <div className="wb-startup-error">
                <h1>{text.connectionFailed}</h1>
                <p role="alert">{error}</p>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  type="button"
                  className="wb-button"
                  onClick={onRetry}
                >
                  {text.retry}
                </Button>
              </div>
            ) : (
              <div className="wb-startup-conversation" aria-hidden="true">
                <div className="wb-startup-placeholders">
                  <span />
                  <span />
                  <span />
                </div>
                <div className="wb-startup-composer" />
              </div>
            )}
            {api?.window && (
              <div className="wb-titlebar-actions">
                <WindowControls api={api} text={text} onError={onError} />
              </div>
            )}
          </main>
        </div>
      </div>
    </TooltipProvider>
  );
}
