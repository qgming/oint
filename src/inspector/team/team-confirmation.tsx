import { Text, type ViewRef } from "nsh";
import type { CollaborationCopy } from "../../collaboration/copy";
import { ModalDialog } from "../../design/modal-dialog";

export interface TeamConfirmation { action: "close" | "shutdown"; name?: string }

export function TeamConfirmationDialog(props: { value: TeamConfirmation | null; text: CollaborationCopy; busy: boolean; onCancel(): void; onConfirm(): void }) {
  let cancel: ViewRef | undefined;
  const title = () => props.value?.action === "close" ? props.text.closeTeam : props.text.stopMember;
  const description = () => props.value?.action === "close" ? props.text.confirmClose : props.text.confirmStop;
  return <ModalDialog testID="team-confirmation" open={() => !!props.value} title={title} description={description}
    state={{ saving: () => props.busy, error: () => "" }} destructive onClose={props.onCancel} onOpen={() => cancel?.focus()}
    cancelRef={(value) => { cancel = value; }} cancelLabel={props.text.cancel} cancelTestID="team-confirm-cancel"
    confirmTestID="team-confirm-submit" confirmLabel={title} onConfirm={props.onConfirm}>
    <Text class="text-xs leading-5 text-muted-foreground">{description()}</Text>
    {!!props.value?.name && <Text class="text-sm font-medium">{props.value.name}</Text>}
  </ModalDialog>;
}
