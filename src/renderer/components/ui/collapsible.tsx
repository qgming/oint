// Adapted from shadcn/ui base-nova (MIT). See THIRD_PARTY_NOTICES.md.
"use client";

import { Collapsible as CollapsiblePrimitive } from "@animate-ui/react/primitives/base-ui/collapsible";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { collapsibleTransition, useMotionPreference } from "@/renderer/lib/motion";

const CollapsibleContext = createContext<{
  open: boolean;
  panelId: string;
  setPanelId: (id: string) => void;
  triggerRef: { current: HTMLButtonElement | null };
} | null>(null);

function useCollapsibleState() {
  const state = useContext(CollapsibleContext);
  if (!state) throw new Error("Collapsible parts must be inside a Collapsible.");
  return state;
}

function Collapsible({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  ...props
}: CollapsiblePrimitive.Root.Props) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const generatedId = useId();
  const [panelId, setPanelId] = useState(generatedId);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const state = useMemo(() => ({ open, panelId, setPanelId, triggerRef }), [open, panelId]);
  return (
    <CollapsibleContext value={state}>
      <CollapsiblePrimitive.Root
        data-slot="collapsible"
        {...props}
        open={open}
        onOpenChange={(next, details) => {
          onOpenChange?.(next, details);
          if (!details.isCanceled && controlledOpen === undefined) setInternalOpen(next);
        }}
      />
    </CollapsibleContext>
  );
}

function CollapsibleTrigger({ ref, ...props }: CollapsiblePrimitive.Trigger.Props) {
  const { panelId, triggerRef } = useCollapsibleState();
  const setTrigger = useCallback(
    (node: HTMLButtonElement | null) => {
      triggerRef.current = node;
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref, triggerRef],
  );
  return (
    <CollapsiblePrimitive.Trigger
      data-slot="collapsible-trigger"
      aria-controls={panelId}
      ref={setTrigger}
      {...props}
    />
  );
}

type CollapsibleContentProps = Omit<CollapsiblePrimitive.Panel.Props, "children"> & {
  children?: ReactNode;
  keepMounted?: boolean;
};

function CollapsibleContent({
  keepMounted = false,
  children,
  id,
  ref,
  ...props
}: CollapsibleContentProps) {
  const { open, panelId, setPanelId, triggerRef } = useCollapsibleState();
  const reducedMotion = useMotionPreference();
  const panel = useRef<HTMLDivElement>(null);
  const setPanel = useCallback(
    (node: HTMLDivElement | null) => {
      panel.current = node;
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref],
  );

  useLayoutEffect(() => {
    if (id) setPanelId(id);
  }, [id, setPanelId]);

  useLayoutEffect(() => {
    if (!open && panel.current?.contains(document.activeElement)) triggerRef.current?.focus();
  }, [open, triggerRef]);

  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      {...props}
      ref={setPanel}
      id={id ?? panelId}
      aria-hidden={!open || undefined}
      keepMounted={keepMounted}
      transition={reducedMotion ? { duration: 0 } : collapsibleTransition}
      exitTransition={reducedMotion ? { duration: 0 } : collapsibleTransition}
    >
      {children}
    </CollapsiblePrimitive.Panel>
  );
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger, useCollapsibleState };
