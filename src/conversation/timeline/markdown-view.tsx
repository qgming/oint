import { TextView, type TextViewClasses } from "nsh/base";
import { t } from "../../i18n";

const MARKDOWN_CLASSES: TextViewClasses = {
  root: "gap-2.5 text-sm leading-6",
  heading1: "mt-1.5 text-lg font-semibold leading-snug",
  heading2: "mt-1.5 text-base font-semibold leading-snug",
  heading3: "mt-1 text-sm font-semibold leading-snug",
  blockquote: "border-l-2 border-border pl-3 text-muted-foreground",
  code: "rounded-sm bg-muted px-1 py-0.5 font-mono text-[12.5px]",
  codeBlock: "overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30",
  codeBlockCode: "font-mono text-[12.5px] leading-5",
  table: "overflow-hidden rounded-lg border border-border",
  link: "underline underline-offset-2",
};

const MUTED_MARKDOWN_CLASSES: TextViewClasses = {
  ...MARKDOWN_CLASSES,
  root: "gap-2 text-sm leading-6 text-muted-foreground",
};

const codeBlockActions = () => [{ id: "copy", label: t("timeline.copy") }];
const STREAMING_OPTIONS = { streaming: true };

export function MarkdownView(props: {
  markdown: string;
  streaming?: boolean;
  muted?: boolean;
  class?: string;
}) {
  return (
    <TextView
      markdown={props.markdown}
      options={props.streaming ? STREAMING_OPTIONS : undefined}
      classes={props.muted ? MUTED_MARKDOWN_CLASSES : MARKDOWN_CLASSES}
      codeBlockActions={codeBlockActions()}
      links="open"
      selectable
      class={props.class}
    />
  );
}
