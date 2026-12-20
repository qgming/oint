import type { Message } from "../workbench";
import { TraceRow } from "./timeline/trace-row";
import type { ConversationRow } from "./conversation-rows";
import type { CollaborationState } from "../collaboration/types";

export function MessageRow(props: { message: Message; streaming: boolean }) {
  return <TraceRow row={{ key: props.message.id, message: props.message, process: [], timeline: [], active: props.streaming }} />;
}

export function ConversationMessageRow(props: {
  row: ConversationRow;
  sessionId?: string;
  embedded?: boolean;
  projectId?: string;
  projectPath?: string;
  collaboration?: CollaborationState | null;
  onInspectAgent?(id: string): void;
}) {
  return (
    <TraceRow
      row={props.row}
      sessionId={props.sessionId}
      embedded={props.embedded}
      projectId={props.projectId}
      projectPath={props.projectPath}
      collaboration={props.collaboration}
      onInspectAgent={props.onInspectAgent}
    />
  );
}
