import type { CollaborationAgent, CollaborationLanguage } from "../../collaboration/types";
import type { AgentCatalog, Project, Session } from "../../workbench";

export interface TeamSurfaceProps {
  session?: Session | null;
  catalog?: AgentCatalog | null;
  sessions?: readonly Session[];
  projects?: readonly Project[];
  language?: CollaborationLanguage;
  onSelectSession?(id: string): void;
  onOpenAgentTab?(agent: CollaborationAgent): void;
}
