import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import { messageText, toolInput, NATIVE_TRANSCRIPT_MESSAGE_PREFIX, type Message } from "../../workbench";
import { utf8Bytes } from "../../utf8";
import { t } from "../../i18n";

export function canRetainLoadedBody(
  previousId: string,
  currentId: string,
  previousTotal: number,
  currentTotal: number,
  previousPreview: string,
  currentPreview: string,
): boolean {
  return previousId === currentId && currentTotal >= previousTotal && currentPreview.startsWith(previousPreview);
}

export const DEFAULT_AUTO_BODY_BYTES = 256 * 1024;
export const FULL_BODY_AUTO_BYTES = 16 * 1024 * 1024;

export function useMessageBody(
  message: () => Message,
  input = false,
  automatic: () => boolean = () => false,
  nativeAutomatic = true,
  maxAutoBytes = DEFAULT_AUTO_BODY_BYTES,
) {
  const body = signal<string | null>(null);
  const loaded = signal(0);
  const reading = signal(false);
  const error = signal("");
  let identity = "";
  let generation = 0;
  const preview = computed(() => input ? message().toolInput : message().text);
  const total = computed(() => input ? message().toolInputBytes : message().textBytes);
  const text = computed(() => body() ?? preview());
  const previewBytes = computed(() => !input && !message().textTruncated ? total() : utf8Bytes(preview()));
  const offset = computed(() => loaded() || previewBytes());
  const remaining = computed(() => offset() < total());
  const exceedsAutoLimit = computed(() => !message().id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX) && total() > maxAutoBytes);
  let previousPreview = "";
  let previousTotal = 0;
  cleanup(() => { generation += 1; });

  effect(() => {
    const current = message();
    const currentPreview = preview();
    const currentTotal = total();
    const sameMessage = identity === current.id;
    const sameContent = sameMessage && currentTotal === previousTotal && currentPreview === previousPreview;
    if (sameContent) return;
    const appended = canRetainLoadedBody(identity, current.id, previousTotal, currentTotal, previousPreview, currentPreview);
    identity = current.id;
    previousPreview = currentPreview;
    previousTotal = currentTotal;
    if (!appended) {
      generation += 1;
      // Most streaming deltas retain the loaded body; skip no-op writes so the
      // effect does not invalidate the surrounding graph on every token.
      untracked(() => {
        if (body() !== null) body.set(null);
        if (loaded() !== 0) loaded.set(0);
        if (reading()) reading.set(false);
      });
    }
    untracked(() => { if (error()) error.set(""); });
  });

  const loadMore = async () => {
    if (reading() || !remaining()) return;
    const id = message().id;
    const current = text();
    const start = offset();
    const request = generation;
    const valid = () => request === generation && id === message().id;
    reading.set(true);
    error.set("");
    try {
      const chunk = await (input ? toolInput(id, start) : messageText(id, start));
      if (!valid()) return;
      if (!chunk) throw new Error(input ? t("timeline.readInputFailed") : t("timeline.readTextFailed"));
      batch(() => {
        body.set(current + chunk);
        loaded.set(start + utf8Bytes(chunk));
      });
    } catch (reason) {
      if (valid()) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (valid()) reading.set(false);
    }
  };

  effect(() => {
    const native = message().id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX);
    if ((automatic() || native && nativeAutomatic) && remaining() && !reading() && !error() && (native || total() <= maxAutoBytes)) void loadMore();
  });

  return { text, remaining, reading, error, exceedsAutoLimit, loadMore };
}
