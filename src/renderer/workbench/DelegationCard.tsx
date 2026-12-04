import { ChevronRight, Square } from "lucide-react";
import { BACKEND_LABELS, type DelegationTask } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { Markdown } from "./Markdown";
import { isActive, statusLabel, type UIStrings } from "./strings";
export function DelegationCard({
  task,
  language,
  text,
  onSelect,
  onStop,
}: {
  task: DelegationTask;
  language: string;
  text: UIStrings;
  onSelect: (id: string) => void;
  onStop: (id: string) => void;
}) {
  return (
    <section className={`wb-delegation task-${task.status}`}>
      <div className="wb-delegation-top">
        <AgentIcon backend={task.backend} size={18} />
        <strong>{BACKEND_LABELS[task.backend]}</strong>
        <span>{text.childAgent}</span>
        <span className={`wb-status status-${task.status}`}>
          <span className="wb-status-dot" />
          {statusLabel(task.status, language)}
        </span>
      </div>
      <p>{task.task}</p>
      {task.result && (
        <details className="wb-task-result" open={task.status === "failed"}>
          <summary>{text.result}</summary>
          <Markdown text={task.result} />
        </details>
      )}
      <div className="wb-delegation-actions">
        <button
          type="button"
          className="wb-text-button"
          onClick={() => onSelect(task.childSessionId)}
        >
          {text.openChild}
          <ChevronRight size={14} />
        </button>
        {isActive(task.status) && (
          <button
            type="button"
            className="wb-text-button wb-danger-text"
            onClick={() => onStop(task.childSessionId)}
            disabled={task.status === "stopping"}
          >
            <Square size={11} />
            {text.stopChild}
          </button>
        )}
      </div>
    </section>
  );
}
