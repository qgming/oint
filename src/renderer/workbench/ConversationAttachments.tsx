import { FileText, ImageIcon, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  AttachmentAction,
  AttachmentActions,
  Attachment as AttachmentCard,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/renderer/components/ui/attachment";
import type { Attachment } from "@/shared/workbench";
import type { AttachmentPreviews } from "./attachment-previews";
import type { UIStrings } from "./strings";

function NativeAttachment({
  attachment,
  previews,
  eager,
  text,
  onView,
  onRemove,
}: {
  attachment: Attachment;
  previews: AttachmentPreviews;
  eager: boolean;
  text: UIStrings;
  onView(attachment: Attachment): void;
  onRemove?(id: string): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  const [source, setSource] = useState<string>();
  const image = attachment.mimeType.startsWith("image/");
  useEffect(() => {
    if (eager || !image || !root.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry?.isIntersecting ?? false),
      {
        root: root.current.closest('[data-slot="message-scroller-viewport"]'),
        rootMargin: "200px",
      },
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [eager, image]);
  useEffect(() => {
    setSource(undefined);
    if (!image || (!eager && !visible)) return;
    let active = true;
    const request = previews.request(attachment.path);
    void request.promise.then((next) => {
      if (active) setSource(next);
    });
    return () => {
      active = false;
      request.release();
    };
  }, [previews, attachment.path, image, eager, visible]);
  return (
    <AttachmentCard ref={root} data-attachment-id={attachment.id} size="sm">
      <AttachmentMedia variant={image ? "image" : "icon"}>
        {source ? (
          <img
            src={source}
            alt={attachment.name}
            onError={() => {
              previews.invalidate(attachment.path);
              setSource(undefined);
            }}
          />
        ) : image ? (
          <ImageIcon />
        ) : (
          <FileText />
        )}
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>{attachment.name}</AttachmentTitle>
      </AttachmentContent>
      <AttachmentTrigger
        aria-label={`${text.viewAttachment}: ${attachment.name}`}
        onClick={() => onView(attachment)}
      />
      {onRemove && (
        <AttachmentActions>
          <AttachmentAction
            type="button"
            aria-label={`${text.removeAttachment}: ${attachment.name}`}
            onClick={() => onRemove(attachment.id)}
          >
            <X />
          </AttachmentAction>
        </AttachmentActions>
      )}
    </AttachmentCard>
  );
}

export function NativeAttachments({
  attachments,
  previews,
  eager = false,
  text,
  onView,
  onRemove,
}: {
  attachments: Attachment[];
  previews: AttachmentPreviews;
  eager?: boolean;
  text: UIStrings;
  onView(attachment: Attachment): void;
  onRemove?(id: string): void;
}) {
  return (
    <AttachmentGroup>
      {attachments.map((attachment) => (
        <NativeAttachment
          key={attachment.id}
          attachment={attachment}
          previews={previews}
          eager={eager}
          text={text}
          onView={onView}
          onRemove={onRemove}
        />
      ))}
    </AttachmentGroup>
  );
}
