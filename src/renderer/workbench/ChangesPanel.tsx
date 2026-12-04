import { FileDiff, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ChangeSummary, WorkbenchApi, WorkbenchProject } from "@/shared/workbench";
import type { UIStrings } from "./strings";

export function ChangesPanel({
  project,
  text,
  api,
  onClose,
}: {
  project: WorkbenchProject;
  text: UIStrings;
  api: WorkbenchApi;
  onClose: () => void;
}) {
  const [summary, setSummary] = useState<ChangeSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setSummary(await api.changes(project.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, [api, project.id]);
  useEffect(() => {
    setSummary(null);
    void load();
  }, [load]);
  return (
    <aside className="wb-changes-panel" aria-label={text.projectChanges}>
      <header className="wb-changes-header">
        <h2>
          <FileDiff size={17} />
          {text.changes}
        </h2>
        <div>
          <button
            type="button"
            className="wb-icon-button"
            aria-label={text.refresh}
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw size={16} className={busy ? "wb-spinning" : undefined} />
          </button>
          <button
            type="button"
            className="wb-icon-button"
            aria-label={text.close}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
      </header>
      <div className="wb-changes-context">
        <strong>{project.name}</strong>
        <p>{text.changeScope}</p>
      </div>
      {error && (
        <p role="alert" className="wb-error-text wb-panel-error">
          {error}
        </p>
      )}
      {busy && !summary && <p className="wb-panel-empty">{text.loadingChanges}</p>}
      {summary && (
        <div className="wb-changes-scroll">
          {summary.description && <p className="wb-change-description">{summary.description}</p>}
          {summary.files.length > 0 && (
            <ul className="wb-change-files">
              {summary.files.map((file) => (
                <li key={file.path}>
                  <span className="wb-file-change-status">{file.status}</span>
                  <span title={file.path}>{file.path}</span>
                </li>
              ))}
            </ul>
          )}
          {summary.diff ? (
            <pre className="wb-diff">
              <code>
                {summary.diff.split("\n").map((line, index) => {
                  const kind =
                    line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")
                      ? "heading"
                      : line.startsWith("+")
                        ? "added"
                        : line.startsWith("-")
                          ? "removed"
                          : line.startsWith("@@")
                            ? "hunk"
                            : "context";
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: Stateless diff lines may repeat; offsets identify them within a complete snapshot.
                    <span key={`${index}:${line.slice(0, 24)}`} className={`wb-diff-${kind}`}>
                      {line || " "}
                      {"\n"}
                    </span>
                  );
                })}
              </code>
            </pre>
          ) : (
            summary.source === "git" &&
            summary.files.length === 0 && <p className="wb-panel-empty">{text.noChanges}</p>
          )}
        </div>
      )}
    </aside>
  );
}
