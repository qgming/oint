import { computed, context, openUrl, Text } from "nsh";
import { Button, TextView, type TextViewClasses } from "nsh/base";
import { t } from "../../i18n";
import { relativeProjectPath, safeUrl } from "./tool-presentation";

export const ConversationFiles = context<{
  root(): string;
  open(path: string, line?: number): void;
} | null>(null);

export function ConversationFileText(props: { path?: string; label: string; line?: number; testID?: string }) {
  const files = ConversationFiles();
  const target = computed(() => files && props.path && relativeProjectPath(files.root(), props.path));
  const textClass = "min-w-0 truncate font-mono text-xs font-medium text-foreground";
  return (
    <If when={target()} else={<Text class={textClass + " flex-1"}>{props.label}</Text>}>
      {(path) => (
        <Button
          testID={props.testID}
          class="group min-w-0 flex-1 flex-row items-center rounded text-left hover:text-primary focus-visible:bg-accent"
          accessibilityLabel={t("timeline.detail.open", { title: props.label })}
          onPress={() => files?.open(path(), props.line)}
        >
          <Text class={textClass + " group-hover:text-primary group-hover:underline"}>{props.label}</Text>
        </Button>
      )}
    </If>
  );
}

export function projectFileLink(root: string, url: string) {
  // Local Markdown destinations may include a drive, a file URI and a source location.
  let path = url.trim().replace(/^file:(?:\/\/(?:localhost)?)?(?=\/(?!\/))/i, "");
  const anchor = path.match(/#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i);
  try {
    path = decodeURIComponent(path.split(/[?#]/, 1)[0]!);
  } catch { return null; }
  const location = path.match(/:L?(\d+)(?::\d+|-L?\d+)?$/i);
  if (location) path = path.slice(0, location.index);
  path = path.replace(/^\/(?=[a-z]:[\\/])/i, "");
  if (!path || /[\\/]$/.test(path) || path.replace(/^[a-z]:[\\/]/i, "").includes(":")) return null;
  const relative = relativeProjectPath(root, path);
  if (!relative) return null;
  const line = Number(anchor?.[1] ?? location?.[1]);
  return { path: relative, line: Number.isSafeInteger(line) && line > 0 ? line : undefined };
}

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
  const files = ConversationFiles();
  return (
    <TextView
      markdown={props.markdown}
      options={props.streaming ? STREAMING_OPTIONS : undefined}
      classes={props.muted ? MUTED_MARKDOWN_CLASSES : MARKDOWN_CLASSES}
      codeBlockActions={codeBlockActions()}
      onLinkPress={({ url }) => {
        const external = safeUrl(url);
        if (external) void openUrl(external);
        else if (files) {
          const target = projectFileLink(files.root(), url);
          if (target) files.open(target.path, target.line);
        }
      }}
      selectable
      class={props.class}
    />
  );
}
