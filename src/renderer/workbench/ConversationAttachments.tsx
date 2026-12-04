import { AttachmentPrimitive, useAuiState } from "@assistant-ui/react";
import { File, ImageIcon, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { WorkbenchApi } from "@/shared/workbench";
import { nativeAttachment } from "./conversation-runtime";
import { Modal } from "./Modal";
import { fileSize, type UIStrings } from "./strings";

export function ConversationAttachment({
  api,
  text,
  editable = false,
  disabled = false,
  reportError,
}: {
  api: WorkbenchApi;
  text: UIStrings;
  editable?: boolean;
  disabled?: boolean;
  reportError(error: unknown): void;
}) {
  const attachment = useAuiState((s) => s.attachment);
  const native = nativeAttachment(attachment);
  const [preview, setPreview] = useState("");
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const image = attachment.type === "image";
  useEffect(() => {
    let active = true;
    setPreview("");
    setFailed(false);
    if (image && native?.path)
      void api.attachmentPreview(native.path).then(
        (source) => {
          if (active) setPreview(source);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, [api, image, native?.path]);
  const uploading = attachment.status.type === "running";
  return (
    <AttachmentPrimitive.Root className={`wb-aui-attachment ${image ? "is-image" : ""}`}>
      <button
        type="button"
        className="wb-attachment-open"
        title={attachment.name}
        aria-label={`${text.viewAttachment}: ${attachment.name}`}
        disabled={!native || uploading}
        onClick={() =>
          image && preview
            ? setExpanded(true)
            : native && void api.openPath(native.path).catch(reportError)
        }
      >
        {image ? (
          <span className="wb-image-thumbnail">
            {preview ? (
              <img src={preview} alt={attachment.name} />
            ) : failed || attachment.status.type === "incomplete" ? (
              <ImageIcon size={22} />
            ) : (
              <LoaderCircle size={20} className="wb-spin" />
            )}
          </span>
        ) : uploading ? (
          <LoaderCircle size={20} className="wb-spin" />
        ) : (
          <File size={20} />
        )}
        <span className="wb-attachment-info">
          <AttachmentPrimitive.Name />
          <small>
            {attachment.status.type === "incomplete" || failed
              ? text.attachmentFailed
              : uploading
                ? text.importingAttachment
                : native
                  ? fileSize(native.size)
                  : ""}
          </small>
        </span>
      </button>
      {editable && (
        <AttachmentPrimitive.Remove
          className="wb-icon-button wb-attachment-remove"
          aria-label={`${text.removeAttachment}: ${attachment.name}`}
          disabled={disabled}
        >
          <X size={13} />
        </AttachmentPrimitive.Remove>
      )}
      {expanded && (
        <Modal
          title={attachment.name}
          closeLabel={text.close}
          onClose={() => setExpanded(false)}
          className="wb-image-modal"
          wide
        >
          <img src={preview} alt={attachment.name} />
        </Modal>
      )}
    </AttachmentPrimitive.Root>
  );
}
