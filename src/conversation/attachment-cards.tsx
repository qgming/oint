import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS } from "../design/controls";
import { Hint } from "../design/hint";
import { Icon } from "../design/icons";
import { ImageLightbox } from "../design/image-lightbox";
import type { Attachment } from "../workbench";
import { attachmentExtension, attachmentKind, attachmentPreview } from "./attachments";
import { t } from "../i18n";

export interface AttachmentCardsProps {
  attachments: Attachment[];
  testID: string;
  size?: 56 | 64;
  align?: "start" | "end";
  disabled?: boolean;
  onRemove?(id: string): void;
}

function AttachmentCard(props: { attachment: Attachment; testID: string; size: number; disabled?: boolean; onRemove?(id: string): void }) {
  const loaded = signal<{ hash: string; source: string } | null>(null);
  const failed = signal("");
  const lightboxOpen = signal(false);
  const kind = () => attachmentKind(props.attachment);
  const source = () => loaded()?.hash === props.attachment.hash && failed() !== props.attachment.hash ? loaded()!.source : "";
  const extension = () => attachmentExtension(props.attachment.name).toUpperCase().slice(0, 7) || t("conversation.attachment.file");
  const label = () => `${props.attachment.name} · ${props.attachment.size < 1024 * 1024 ? Math.max(1, Math.round(props.attachment.size / 1024)) + " KiB" : (props.attachment.size / (1024 * 1024)).toFixed(1) + " MiB"}`;
  effect(() => {
    const attachment = props.attachment;
    let active = true;
    if (attachmentKind(attachment) === "image") {
      void attachmentPreview(attachment).then((source) => { if (active) loaded.set({ hash: attachment.hash, source }); })
        .catch(() => { if (active) failed.set(attachment.hash); });
    }
    return () => { active = false; };
  });

  return <View testID={`${props.testID}-${props.attachment.id}`} class="group relative shrink-0" style={{ width: props.size, height: props.size }} accessibilityLabel={label()} tooltip={<Hint text={label()} />}>
    {kind() === "image" && source() ? <>
      <Button testID={`${props.testID}-preview-${props.attachment.id}`} class={`h-full w-full overflow-hidden rounded-[10px] border border-border bg-muted ${FOCUS}`}
        accessibilityLabel={t("conversation.attachment.preview", { name: props.attachment.name })} onPress={() => lightboxOpen.set(true)}>
        <Image testID={`${props.testID}-image-${props.attachment.id}`} src={source()} fadeDuration={0} class="h-full w-full object-cover" accessibilityLabel={props.attachment.name} onError={() => failed.set(props.attachment.hash)} />
      </Button>
      <ImageLightbox open={lightboxOpen()} src={source()} label={props.attachment.name} onClose={() => lightboxOpen.set(false)} />
    </> : <View class="h-full w-full items-center justify-center gap-1 overflow-hidden rounded-[10px] border border-border bg-muted/60 text-muted-foreground">
      <Icon name={kind() === "image" ? failed() === props.attachment.hash ? "imageOff" : "image" : kind() === "code" ? "codeXml" : kind() === "document" ? "fileText" : "file"} size={props.size === 64 ? 24 : 21} />
      <Text class="max-w-full px-1 text-[9px] font-medium leading-3">{extension()}</Text>
    </View>}
    {props.onRemove && <Button testID={`${props.testID}-remove-${props.attachment.id}`}
      class={`absolute -right-1 -top-1 h-5 w-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:text-destructive disabled:text-muted-foreground/40 ${FOCUS}`}
      accessibilityLabel={t("conversation.attachment.remove", { name: props.attachment.name })} tooltip={<Hint text={t("conversation.attachment.removeShort")} />} disabled={props.disabled} onPress={() => props.onRemove?.(props.attachment.id)}><Icon name="close" size={12} /></Button>}
  </View>;
}

export function AttachmentCards(props: AttachmentCardsProps) {
  const size = () => props.size ?? 64;
  return <Scroll testID={props.testID} horizontal class="min-w-0 w-full shrink-0" style={{ height: size() + 12 }}
    contentClass={`min-w-full flex-row items-center gap-2 px-1 py-1.5 ${props.align === "end" ? "justify-end" : "justify-start"}`} keyboardShouldPersistTaps="handled">
    <Each of={props.attachments} key={(attachment) => attachment.id}>
      {(attachment) => <AttachmentCard attachment={attachment()} testID={props.testID} size={size()} disabled={props.disabled} onRemove={props.onRemove} />}
    </Each>
  </Scroll>;
}
