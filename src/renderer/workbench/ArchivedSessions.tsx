import { Archive, ArchiveRestore, LoaderCircle, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/renderer/components/ui/button";
import {
  BACKEND_LABELS,
  type WorkbenchApi,
  type WorkbenchProject,
  type WorkbenchSession,
} from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import type { UIStrings } from "./strings";

export function ArchivedSessions({
  sessions,
  projects,
  api,
  text,
  language,
  onDelete,
}: {
  sessions: WorkbenchSession[];
  projects: WorkbenchProject[];
  api: WorkbenchApi;
  text: UIStrings;
  language: string;
  onDelete: (session: WorkbenchSession) => void;
}) {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState("");
  const busy = useRef(false);
  const archived = sessions
    .filter(
      (session): session is WorkbenchSession & { archivedAt: number } =>
        session.archivedAt !== undefined &&
        !session.parentSessionId &&
        !session.teamLeadSessionId &&
        session.teamRole !== "teammate",
    )
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  async function restore(id: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(id);
    setError("");
    try {
      await api.restoreSession(id);
      toast.success(text.sessionRestored, { duration: 2500 });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  return (
    <>
      <h3 className="wb-settings-page-title">{text.archives}</h3>
      <p className="wb-settings-description">{text.archivesDescription}</p>
      {error && (
        <p className="wb-error-text" role="alert">
          {error}
        </p>
      )}
      {archived.length === 0 ? (
        <div className="wb-archive-empty">
          <Archive size={28} strokeWidth={1.5} aria-hidden="true" />
          <p>{text.archivesEmpty}</p>
          <span>{text.archivesEmptyHint}</span>
        </div>
      ) : (
        <ul className="wb-archive-list" aria-label={text.archives}>
          {archived.map((session) => (
            <li key={session.id} className="wb-archive-row">
              <AgentIcon backend={session.backend} size={18} />
              <div className="wb-archive-copy">
                <p className="wb-archive-title" title={session.title}>
                  {session.title}
                </p>
                <div className="wb-archive-meta">
                  <span title={projects.find((item) => item.id === session.projectId)?.path}>
                    {projects.find((item) => item.id === session.projectId)?.name}
                  </span>
                  <span>{BACKEND_LABELS[session.backend]}</span>
                  <time
                    dateTime={new Date(session.archivedAt).toISOString()}
                    title={new Date(session.archivedAt).toLocaleString(language)}
                  >
                    {new Date(session.archivedAt).toLocaleDateString(language, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    })}
                  </time>
                </div>
              </div>
              <div className="wb-archive-actions">
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-button wb-archive-restore"
                  aria-label={`${text.restoreSession}: ${session.title}`}
                  disabled={Boolean(pending)}
                  onClick={() => void restore(session.id)}
                >
                  {pending === session.id ? (
                    <LoaderCircle size={14} className="wb-spinning" />
                  ) : (
                    <ArchiveRestore size={14} />
                  )}
                  {text.restoreSession}
                </Button>
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-icon-button wb-archive-delete"
                  aria-label={`${text.delete}: ${session.title}`}
                  title={text.delete}
                  disabled={Boolean(pending)}
                  onClick={() => onDelete(session)}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
