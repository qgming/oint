import { cleanup, computed, signal } from "nsh";
import { t } from "../i18n";
import { isPrimarySession } from "../navigation/navigation";
import { openSideConversation, type Session } from "../workbench";

export function canOpenSideSession(parent: Session | null | undefined): parent is Session {
  return !!parent?.id && parent.id !== "draft-home" && !parent.archived && isPrimarySession(parent);
}

interface SideRequest {
  busy?: boolean;
  error?: string;
  session?: Session;
}

export function createSideSession(options: {
  parent(): Session | null | undefined;
  sessions(): readonly Session[];
  refresh(): Promise<void>;
}) {
  const requests = signal(new Map<string, SideRequest>());
  let disposed = false;
  cleanup(() => { disposed = true; });

  const update = (parentId: string, request?: SideRequest) => {
    if (disposed) return;
    const next = new Map(requests());
    if (request) next.set(parentId, request);
    else next.delete(parentId);
    requests.set(next);
  };
  const known = (parentId: string) => options.sessions().find((item) => item.ownerKind === "side" && item.ownerId === parentId);
  const current = computed(() => requests().get(options.parent()?.id ?? ""));
  const session = computed(() => {
    const parent = options.parent();
    if (!parent || parent.id === "draft-home" || !isPrimarySession(parent)) return undefined;
    return known(parent.id) ?? (parent.archived ? undefined : current()?.session);
  });
  const busy = () => !!current()?.busy;
  const error = () => current()?.error ?? "";

  const create = async (parentId: string) => {
    update(parentId, { busy: true });
    try {
      const result = await openSideConversation(parentId);
      if (disposed) return;
      if ((result.ownerKind && result.ownerKind !== "side") || (result.ownerId && result.ownerId !== parentId)) {
        throw new Error(t("workspace.error.historyChanged"));
      }
      update(parentId, { session: { ...result, ownerKind: "side", ownerId: parentId } });
      await options.refresh();
      if (!disposed && known(parentId)) update(parentId);
    } catch (reason) {
      if (!disposed && requests().get(parentId)?.busy) {
        update(parentId, { error: reason instanceof Error ? reason.message : String(reason) });
      }
    }
  };
  const open = () => {
    const parent = options.parent();
    if (!disposed && canOpenSideSession(parent) && !session() && !busy()) void create(parent.id);
  };
  return { session, busy, error, open };
}
