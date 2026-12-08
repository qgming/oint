import { ScrollText } from "lucide-react";
import { useState } from "react";
import { Markdown } from "@/renderer/components/markdown";
import { Button } from "@/renderer/components/ui/button";
import { Modal } from "./Modal";
import type { UIStrings } from "./strings";

export function ReleaseNotesDialog({ markdown, text }: { markdown: string; text: UIStrings }) {
  const [open, setOpen] = useState(false);
  if (!markdown.trim()) return null;

  return (
    <>
      <Button
        variant="unstyled"
        size="unstyled"
        type="button"
        className="wb-button wb-button-small"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ScrollText size={14} aria-hidden="true" />
        <span>{text.viewReleaseNotes}</span>
      </Button>
      {open && (
        <Modal
          title={text.releaseNotes}
          closeLabel={text.close}
          onClose={() => setOpen(false)}
          className="wb-release-notes-modal"
        >
          <div className="wb-release-notes">
            <Markdown isAnimating={false}>{markdown}</Markdown>
          </div>
        </Modal>
      )}
    </>
  );
}
