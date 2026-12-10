"use client";

import { createMathPlugin } from "@streamdown/math";
import type * as React from "react";
import {
  defaultTranslations,
  type ExtraProps,
  Streamdown,
  type StreamdownProps,
  useIsCodeFenceIncomplete,
} from "streamdown";
import { useHighlightedCode } from "@/renderer/hooks/use-highlighted-code";
import { useUIStrings } from "@/renderer/lib/ui-locale";
import { cn } from "@/renderer/lib/utils";
import "katex/dist/katex.min.css";
import "./markdown-math.css";
import { MermaidDiagram } from "./mermaid-diagram";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "./ui/code-block";

// Official shadcn/ui Code Block → Markdown pattern.
function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete();
  const lines = useHighlightedCode(code, language);
  const t = useUIStrings();

  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>{language || t("text")}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} disabled={incomplete} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent>
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function MarkdownCode({
  node,
  className,
  children,
  ...props
}: React.ComponentProps<"code"> & ExtraProps) {
  const incomplete = useIsCodeFenceIncomplete();

  if (!("data-block" in props)) {
    return (
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]" {...props}>
        {children}
      </code>
    );
  }

  const code = typeof children === "string" ? children : "";
  const language = /language-(\S+)/.exec(className ?? "")?.[1] ?? "";

  if (language.toLowerCase() === "mermaid" && !incomplete) {
    return <MermaidDiagram code={code} />;
  }

  return <MarkdownCodeBlock code={code} language={language} />;
}

function MarkdownImage({
  node,
  className,
  alt,
  ...props
}: React.ComponentProps<"img"> & ExtraProps) {
  return <img {...props} alt={alt ?? ""} className={cn("h-auto max-w-full", className)} />;
}

const defaultComponents = { code: MarkdownCode, img: MarkdownImage };
const defaultPlugins = {
  math: createMathPlugin({
    singleDollarTextMath: true,
    errorColor: "var(--wb-danger, #b4434d)",
  }),
};
const defaultRemend = { inlineKatex: true };

export function Markdown({ className, components, plugins, remend, ...props }: StreamdownProps) {
  const t = useUIStrings();
  const translations = Object.fromEntries(
    Object.entries(defaultTranslations).map(([key, value]) => [key, t(value)]),
  );
  return (
    <Streamdown
      controls={false}
      components={components ? { ...defaultComponents, ...components } : defaultComponents}
      translations={translations}
      {...props}
      className={cn("wb-markdown", className)}
      plugins={plugins ? { ...defaultPlugins, ...plugins } : defaultPlugins}
      remend={remend ? { ...defaultRemend, ...remend } : defaultRemend}
    />
  );
}
