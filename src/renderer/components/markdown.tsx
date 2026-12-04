"use client";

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
  if (!("data-block" in props)) {
    return (
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]" {...props}>
        {children}
      </code>
    );
  }

  return (
    <MarkdownCodeBlock
      code={typeof children === "string" ? children : ""}
      language={/language-(\S+)/.exec(className ?? "")?.[1] ?? ""}
    />
  );
}

const components = { code: MarkdownCode };

export function Markdown(props: StreamdownProps) {
  const t = useUIStrings();
  const translations = Object.fromEntries(
    Object.entries(defaultTranslations).map(([key, value]) => [key, t(value)]),
  );
  return (
    <Streamdown controls={false} components={components} translations={translations} {...props} />
  );
}
