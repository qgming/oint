import { Clipboard, Image, effect, openUrl, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import { FOCUS, QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";
import type { CollaborationState } from "../../collaboration/types";
import { readImage, type Message } from "../../workbench";
import type { ConversationMessage } from "../conversation-rows";
import { useMessageBody } from "./message-body";
import { presentTool, relativeProjectPath, safeUrl } from "./tool-presentation";

function outputLanguage(input: unknown): string {
  try {
    const fields = typeof input === "string" ? JSON.parse(input) as Record<string, unknown> : input as Record<string, unknown>;
    const path = [fields.file_path, fields.filePath, fields.path].find((value): value is string => typeof value === "string");
    const extension = path?.split(/[?#]/, 1)[0]?.split(".").pop()?.toLowerCase();
    const languages: Record<string, string> = {
      c: "c", cc: "cpp", cpp: "cpp", cs: "csharp", css: "css", go: "go", h: "c", hpp: "cpp",
      html: "html", java: "java", js: "javascript", jsx: "jsx", json: "json", kt: "kotlin",
      md: "markdown", mjs: "javascript", py: "python", rb: "ruby", rs: "rust", sh: "bash",
      sql: "sql", toml: "toml", ts: "typescript", tsx: "tsx", txt: "text", vue: "html",
      xml: "xml", yaml: "yaml", yml: "yaml",
    };
    return extension ? languages[extension] ?? "text" : "text";
  } catch {
    return "text";
  }
}

function ProjectImage(props: { src?: string; path?: string; projectId: string; projectPath: string }) {
  const image = signal("");
  const error = signal("");
  let request = 0;
  effect(() => {
    const current = props.src;
    const id = ++request;
    if (current) { image.set(current); error.set(""); return; }
    if (!props.path || !props.projectId) return;
    const path = relativeProjectPath(props.projectPath, props.path);
    image.set(""); error.set("");
    if (!path) { error.set("图片路径不在当前项目目录中"); return; }
    readImage(props.projectId, path).then((preview) => {
      if (id !== request) return;
      image.set(preview);
    }).catch((reason) => { if (id === request) error.set(reason instanceof Error ? reason.message : "读取图片失败"); });
  });
  return <View class="gap-1">
    {image() ? <View class="overflow-hidden rounded-xl border border-border bg-muted"><Image src={image()} accessibilityLabel={props.path?.split(/[\\/]/).at(-1) || "工具结果图片"} class="max-h-96 w-full object-contain" /></View> : <View class="rounded-lg border border-border bg-muted/40 px-3 py-4"><Text class="text-xs text-muted-foreground">{error() || "加载图片中…"}</Text></View>}
  </View>;
}

export function ToolDetails(props: { message: Message; streaming: boolean; projectId?: string; projectPath?: string; collaboration?: CollaborationState | null; onInspectAgent?(id: string): void }) {
  const input = useMessageBody(() => props.message, true);
  const output = useMessageBody(() => props.message, false, () => props.streaming);
  const presentation = () => presentTool({ ...props.message, text: output.text() });
  const outputDocument = () => ({ blocks: [{ type: "codeBlock" as const, language: outputLanguage(input.text()), code: presentation().outputText, wrap: true }] });
  const detail = () => presentation();
  const shellDocument = () => ({ blocks: [{ type: "codeBlock" as const, language: "bash", code: detail().shell?.command ?? "", wrap: true }] });
  const copy = async (text: string) => { if (text) await Clipboard.writeText(text); };
  const openReference = async (url: string) => { const target = safeUrl(url); if (target) await openUrl(target); };
  const inputDocumentFor = () => ({ blocks: [{ type: "codeBlock" as const, language: "json", code: JSON.stringify(detail().input, null, 2) ?? input.text(), wrap: true }] });
  const imageItems = () => detail().images.length ? detail().images : detail().imagePath ? [{ source: "", name: detail().imagePath! }] : [];
  const agent = () => detail().agent ?? { task: "", taskId: "", requestId: "", childSessionId: "", status: "", result: "" };
  const collaborationKind = () => (props.message as ConversationMessage).collaborationKind;
  const delegation = () => props.collaboration?.tasks.find((task) => task.taskId === agent().taskId || task.childSessionId === agent().childSessionId && task.task === agent().task);
  const child = () => props.collaboration?.agents.find((entry) => entry.id === agent().childSessionId);

  if (collaborationKind() === "message" || collaborationKind() === "receipt") return <View testID={`collaboration-message-${props.message.id}`} class="gap-2 rounded-lg border border-border bg-muted/25 p-3">
    <View class="flex-row items-center gap-2"><Icon name={collaborationKind() === "receipt" ? "inspectorAgents" : "usersRound"} size={13} class="text-muted-foreground" /><Text class="text-[11px] text-muted-foreground">{child()?.name || (props.message as ConversationMessage).collaborationAgentId || "协作成员"}</Text></View>
    <TextView markdown={props.message.text} class="text-xs leading-5" selectable />
    {!!agent().childSessionId && props.onInspectAgent && <Button class={QUIET_BUTTON + " self-start text-primary"} onPress={() => props.onInspectAgent?.(agent().childSessionId)}><Text>查看子代理</Text><Icon name="external" size={13} /></Button>}
  </View>;

  return <View class="gap-3 py-2">
    {detail().shell && <View testID={`tool-command-${props.message.id}`} class="overflow-hidden rounded-lg border border-border bg-muted/40">
      <View class="flex-row items-start gap-2 px-3 py-2"><Icon name="terminal" size={13} class="mt-0.5 text-muted-foreground" /><TextView document={shellDocument()} class="min-w-0 flex-1 font-mono text-xs leading-5" selectable /><Button class={QUIET_BUTTON} accessibilityLabel="复制命令" tooltip="复制命令" onPress={() => { void copy(detail().shell?.command ?? ""); }}><Icon name="copy" size={13} /></Button></View>
      {!!detail().shell!.cwd && <Text class="px-3 pb-2 text-[11px] text-muted-foreground">{detail().shell!.cwd}</Text>}
      {!!detail().shell!.output && <View class="border-t border-border px-3 py-2"><TextView document={{ blocks: [{ type: "codeBlock", language: "text", code: detail().shell!.output, wrap: true }] }} class="max-h-64 text-xs leading-5" selectable /></View>}
      {detail().shell!.exitCode !== undefined && <View class="flex-row items-center gap-1 border-t border-border px-3 py-1.5"><Icon name={detail().shell!.exitCode === 0 ? "check" : "warning"} size={12} class={detail().shell!.exitCode === 0 ? "text-muted-foreground" : "text-destructive"} /><Text class={"text-[11px] " + (detail().shell!.exitCode === 0 ? "text-muted-foreground" : "text-destructive")}>退出代码 {detail().shell!.exitCode}</Text></View>}
    </View>}
    {!!detail().plan?.length && <View testID={`tool-plan-${props.message.id}`} class="gap-1 rounded-lg border border-border bg-muted/25 p-3">
      <View class="flex-row items-center justify-between gap-2"><Text class="text-[11px] font-medium">执行计划</Text><Text class="text-[11px] text-muted-foreground">{detail().plan!.filter((step) => step.status === "completed").length}/{detail().plan!.length}</Text></View>
      {!!detail().planExplanation && <Text class="text-xs leading-5 text-muted-foreground">{detail().planExplanation}</Text>}
      {detail().plan!.map((step) => <View class="flex-row items-start gap-2 py-1"><Icon name={step.status === "completed" ? "check" : step.status === "in_progress" || step.status === "inProgress" ? "loader" : "pending"} size={13} class="mt-0.5 text-muted-foreground" /><Text class="flex-1 text-xs leading-5">{step.text}</Text></View>)}
    </View>}
    {!!detail().queries.length && <View testID={`tool-search-${props.message.id}`} class="gap-2 rounded-lg border border-border bg-muted/25 p-3">
      {!!detail().queries.length && <Each of={detail().queries} key={(query) => query}>{(query) => <View class="flex-row items-center gap-2"><Icon name="search" size={13} class="text-muted-foreground" /><Text class="text-xs">{query()}</Text></View>}</Each>}
      {!!detail().page && <Button class={QUIET_BUTTON + " self-start text-primary"} onPress={() => { void openReference(detail().page ?? ""); }}><Text class="max-w-96 truncate text-xs">{detail().page}</Text><Icon name="external" size={13} /></Button>}
      {!!detail().results.length && <View class="gap-2 border-t border-border pt-2"><Text class="text-[11px] font-medium text-muted-foreground">搜索结果</Text>{detail().results.map((result) => <Button class={`min-w-0 flex-row items-start gap-2 rounded-md p-2 text-left hover:bg-muted ${FOCUS}`} onPress={() => { void openReference(result.url); }}><Icon name="external" size={13} class="mt-0.5 text-muted-foreground" /><View class="min-w-0 flex-1 gap-0.5"><Text class="text-xs font-medium">{result.title}</Text><Text class="text-[11px] text-muted-foreground">{result.url}</Text>{!!result.snippet && <Text class="text-xs leading-5 text-muted-foreground">{result.snippet}</Text>}</View></Button>)}</View>}
      {!!detail().files.length && <View class="gap-2 border-t border-border pt-2"><Text class="text-[11px] font-medium text-muted-foreground">文件匹配</Text>{detail().files.map((file) => <View class="gap-1 rounded-md bg-background/70 px-2.5 py-2"><View class="flex-row items-center gap-2"><Icon name="file" size={13} class="text-muted-foreground" /><Text class="font-mono text-xs">{file.path}</Text></View>{!!file.snippet && <Text class="text-[11px] leading-4 text-muted-foreground">{file.snippet}</Text>}</View>)}</View>}
    </View>}
    {detail().diffs.map((diff, index) => <View testID={`tool-diff-${props.message.id}-${index}`} class="overflow-hidden rounded-lg border border-border">
      <View class="flex-row items-center gap-2 border-b border-border bg-muted/40 px-3 py-2"><Icon name="fileDiff" size={13} class="text-muted-foreground" /><Text class="min-w-0 flex-1 truncate font-mono text-[11px]">{diff.path || "变更内容"}</Text><Text class="text-[11px] text-emerald-600">+{diff.additions}</Text><Text class="text-[11px] text-destructive">−{diff.deletions}</Text></View>
      <View class="max-h-80 overflow-hidden bg-background px-3 py-2"><Each of={diff.lines} key={(line) => `${diff.path}-${diff.lines.indexOf(line)}`}>{(line) => <Text class={"font-mono text-[11px] leading-5 " + (line().kind === "added" ? "text-emerald-600" : line().kind === "removed" ? "text-destructive" : "text-muted-foreground")}>{line().kind === "added" ? "+ " : line().kind === "removed" ? "− " : "  "}{line().text}</Text>}</Each></View>
    </View>)}
    {imageItems().map((image, index) => <View testID={`tool-image-${props.message.id}-${index}`}><ProjectImage src={image.source || undefined} path={image.name || detail().imagePath} projectId={props.projectId ?? ""} projectPath={props.projectPath ?? ""} /></View>)}
    {!!detail().agent && <View class="gap-2 rounded-lg border border-border bg-muted/25 p-3">
      {!!child() && <View class="flex-row flex-wrap gap-1.5"><Text class="rounded-md bg-background px-2 py-1 text-[11px] text-muted-foreground">{child()?.name}</Text><Text class="rounded-md bg-background px-2 py-1 text-[11px] text-muted-foreground">{child()?.backend}{child()?.model ? " · " + child()?.model : ""}</Text><Text class="rounded-md bg-background px-2 py-1 text-[11px] text-muted-foreground">{child()?.status}</Text></View>}
      {!!delegation()?.task && <View class="gap-1"><Text class="text-[10px] text-muted-foreground">委派任务</Text><TextView markdown={delegation()!.task} class="text-xs leading-5" selectable /></View>}
      {!!agent().task && <View class="gap-1"><Text class="text-[10px] text-muted-foreground">任务</Text><TextView markdown={agent().task} class="text-xs leading-5" selectable /></View>}
      {!!(delegation()?.result || agent().result) && <View class="gap-1 border-t border-border pt-2"><Text class="text-[10px] text-muted-foreground">子代理结果</Text><TextView markdown={delegation()?.result || agent().result} class="text-xs leading-5" selectable /></View>}
      {!!agent().childSessionId && props.onInspectAgent && <Button class={QUIET_BUTTON + " self-start text-primary"} onPress={() => props.onInspectAgent?.(agent().childSessionId)}><Text>查看子代理</Text><Icon name="external" size={13} /></Button>}
    </View>}
    {!detail().shell && !detail().diffs.length && !detail().plan?.length && !detail().queries.length && !detail().files.length && !imageItems().length && !detail().agent && !!input.text() && <View class="gap-1">
      <Text class="text-[10px] font-medium tracking-wide text-muted-foreground">输入</Text>
      <TextView document={inputDocumentFor()} class="text-xs leading-5" selectable />
      {input.remaining() && <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={input.reading()} onPress={() => { void input.loadMore(); }}>
        {input.reading() ? "读取中…" : "展开更多输入"}
      </Button>}
      {!!input.error() && <Text class="text-xs text-destructive">{input.error()}</Text>}
    </View>}
    {!!output.text() && !detail().shell && !detail().diffs.length && !detail().plan?.length && !detail().queries.length && !detail().files.length && !imageItems().length && !detail().agent && <View class="gap-1">
      <Text class="text-[10px] font-medium tracking-wide text-muted-foreground">输出</Text>
      <TextView document={outputDocument()} class="text-xs leading-5" selectable />
      {output.remaining() && <Button class={QUIET_BUTTON + " self-start text-primary"} disabled={output.reading()} onPress={() => { void output.loadMore(); }}>
        {output.reading() ? "读取中…" : "展开更多输出"}
      </Button>}
      {!!output.error() && <Text class="text-xs text-destructive">{output.error()}</Text>}
    </View>}
  </View>;
}
