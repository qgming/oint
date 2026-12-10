"use client";

import type { Mounted } from "pele";
import { useEffect, useRef, useState } from "react";
import { useUIStrings } from "@/renderer/lib/ui-locale";
import { Button } from "./ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "./ui/code-block";
import "./mermaid-diagram.css";

export function MermaidDiagram({ code }: { code: string }) {
  const t = useUIStrings();
  const container = useRef<HTMLDivElement>(null);
  const diagram = useRef<Mounted | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [result, setResult] = useState<{ source: string; error?: string } | null>(null);
  const loading = result?.source !== code;
  const error = loading ? undefined : result?.error;
  const ready = !loading && error === undefined;

  useEffect(() => {
    const element = container.current;
    if (!element) return;

    let cancelled = false;
    let mounted: Mounted | undefined;
    const fail = (cause: unknown) => {
      if (!cancelled) {
        setResult({ source: code, error: cause instanceof Error ? cause.message : String(cause) });
      }
    };

    // Load the renderer only when a completed Mermaid block needs it.
    import("pele")
      .then(({ mount }) => {
        if (cancelled) return;
        mounted = mount(element, code, {
          links: false,
          images: false,
          zoom: {
            labels: {
              zoomIn: t("Zoom in"),
              zoomOut: t("Zoom out"),
              reset: t("Reset zoom and pan"),
            },
          },
          onRender: () => {
            if (cancelled) return;
            const svg = element.querySelector("svg.pele");
            svg?.setAttribute("role", "img");
            if (!svg?.hasAttribute("aria-labelledby")) {
              svg?.setAttribute("aria-label", t("Mermaid chart"));
            }
            setResult({ source: code });
          },
          onError: fail,
        });
        diagram.current = mounted;
      })
      .catch(fail);

    return () => {
      cancelled = true;
      mounted?.destroy();
      diagram.current = null;
      element.replaceChildren();
    };
  }, [code, t]);

  useEffect(() => {
    if (ready && !showSource) diagram.current?.refresh();
  }, [ready, showSource]);

  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>Mermaid</CodeBlockTitle>
        <CodeBlockActions>
          <Button
            variant="ghost"
            size="xs"
            disabled={!ready}
            aria-pressed={showSource}
            onClick={() => setShowSource((current) => !current)}
          >
            {showSource ? t("Show diagram") : t("Show source")}
          </Button>
          <CodeBlockCopyButton value={code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <div
        ref={container}
        data-slot="mermaid-canvas"
        className="min-w-0 overflow-auto p-3"
        hidden={!ready || showSource}
      />
      {loading && (
        <p className="px-3 py-3 text-muted-foreground" role="status">
          {t("Loading diagram…")}
        </p>
      )}
      {error !== undefined && (
        <div className="px-3 pt-2 text-destructive" role="status">
          <p>{t("Failed to render Mermaid chart")}</p>
          <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{error}</pre>
        </div>
      )}
      {(showSource || error !== undefined) && <CodeBlockContent>{code}</CodeBlockContent>}
    </CodeBlock>
  );
}
