import { useContext } from "react";
import { BACKEND_LABELS, type DelegationTask } from "@/shared/workbench";
import { AgentIcon } from "./AgentIcon";
import { SubagentAvatar, SubagentAvatars } from "./SubagentAvatar";
import { statusLabel, strings } from "./strings";
import { SubagentNavigationContext } from "./subagents";

export function DelegationCard({
  task,
  language,
  onSelect,
}: {
  task: DelegationTask;
  language: string;
  onSelect: (id: string) => void;
}) {
  const inspect = useContext(SubagentNavigationContext);
  return (
    <div
      className="shrink-0"
      data-task-id={task.id}
      data-child-session-id={task.childSessionId}
      data-native-status={task.status}
    >
      <SubagentAvatar
        title={task.task}
        description={`${BACKEND_LABELS[task.backend]} · ${statusLabel(task.status, language)}`}
        icon={<AgentIcon backend={task.backend} size={18} />}
        status={task.status}
        onClick={() =>
          inspect
            ? inspect({ kind: "child", sessionId: task.childSessionId })
            : onSelect(task.childSessionId)
        }
      />
    </div>
  );
}

export function DelegationGroup({
  tasks,
  language,
  onSelect,
}: {
  tasks: DelegationTask[];
  language: string;
  onSelect(id: string): void;
}) {
  // Continuations of the same child share one avatar, with the latest attempt's state.
  const children = new Map(tasks.map((task) => [task.childSessionId, task]));
  return (
    <SubagentAvatars label={strings(language).subagents}>
      {[...children.values()].map((task) => (
        <DelegationCard
          key={task.childSessionId}
          task={task}
          language={language}
          onSelect={onSelect}
        />
      ))}
    </SubagentAvatars>
  );
}
