import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/renderer/components/ui/dialog";

export function Modal({
  title,
  closeLabel,
  onClose,
  children,
  wide = false,
  className = "",
  initialFocus,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  initialFocus?: ComponentProps<typeof DialogContent>["initialFocus"];
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={`wb-modal${wide ? " wb-modal-wide" : ""}${className ? ` ${className}` : ""}`}
        showCloseButton={false}
        aria-describedby={undefined}
        initialFocus={initialFocus}
      >
        <header className="wb-modal-header">
          <DialogTitle>{title}</DialogTitle>
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="wb-icon-button"
                aria-label={closeLabel}
              />
            }
          >
            <X size={18} />
          </DialogClose>
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}
