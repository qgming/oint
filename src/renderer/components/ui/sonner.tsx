// Adapted from shadcn/ui base-nova (MIT). See THIRD_PARTY_NOTICES.md.
"use client";

import { CircleCheck, Info, Loader2, OctagonX, TriangleAlert } from "lucide-react";
import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

// The workbench supplies its existing theme instead of a Next.js theme provider.
const Toaster = ({ theme = "system", ...props }: ToasterProps) => (
  <Sonner
    theme={theme}
    className="toaster group"
    icons={{
      success: <CircleCheck className="size-4" />,
      info: <Info className="size-4" />,
      warning: <TriangleAlert className="size-4" />,
      error: <OctagonX className="size-4" />,
      loading: <Loader2 className="size-4 animate-spin" />,
    }}
    style={
      {
        "--normal-bg": "var(--wb-panel)",
        "--normal-text": "var(--wb-text)",
        "--normal-border": "var(--wb-line)",
        "--border-radius": "var(--radius)",
      } as CSSProperties
    }
    toastOptions={{ classNames: { toast: "cn-toast" } }}
    {...props}
  />
);

export { Toaster };
